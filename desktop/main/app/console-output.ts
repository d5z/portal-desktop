// Electron can still write diagnostics after the launching terminal has closed.
// Listen only on the console streams, never on unrelated file or IPC writes.
export function watchConsoleOutput(
  stream: NodeJS.WritableStream,
  onDisconnect: (code: string) => void,
) {
  let reported = false;
  stream.on('error', (error: NodeJS.ErrnoException) => {
    if (error.syscall !== 'write' || (error.code !== 'EIO' && error.code !== 'EPIPE')) throw error;
    if (reported) return;
    reported = true;
    onDisconnect(error.code);
  });
}
