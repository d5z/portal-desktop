const { app } = require('electron');
const { spawn } = require('node:child_process');
const path = require('node:path');

app.whenReady().then(() => {
  const child = spawn(path.resolve('resources/heart-portal'), ['--desktop-computer']);
  let output = '';
  child.stdout.setEncoding('utf8').on('data', value => { output += value; });
  child.stderr.pipe(process.stderr);
  child.once('error', error => { console.error(error.message); app.exit(1); });
  child.once('close', code => {
    try {
      const responses = output.trim().split('\n').map(line => JSON.parse(line));
      const status = responses[0]?.result;
      const list = responses[1];
      if (code !== 0 || status?.authorizedHost !== true) {
        throw new Error('Development Electron could not start the integrated Portal desktop driver.');
      }
      // A trusted client must still be denied data during a screen lock.
      if (status.screenLocked === true) {
        if (list?.error?.code !== 'screen_locked' || list.result !== undefined)
          throw new Error('Expected the locked desktop to reject computer.apps without any data.');
      } else if (!Array.isArray(list?.result?.apps)) {
        throw new Error('Expected computer.apps to list apps on an unlocked desktop.');
      }
      console.log('PORTAL_COMPUTER_RESULT=' + JSON.stringify({ status, apps: list.result?.apps.length, error: list.error?.code }));
      app.exit(0);
    } catch (error) { console.error(error.message); app.exit(1); }
  });
  child.stdin.end([
    { id: 1, operation: 'computer.status', input: {} },
    { id: 2, operation: 'computer.apps', input: {} },
  ].map(request => JSON.stringify(request) + '\n').join(''));
});
