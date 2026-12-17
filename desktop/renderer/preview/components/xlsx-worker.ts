import { readWorkbook, WorkbookLimitError } from '../lib/xlsx-data';
self.onmessage = async (event: MessageEvent<ArrayBuffer | { data: ArrayBuffer }>) => {
  try {
    const input = event.data;
    if (input instanceof ArrayBuffer) self.postMessage({ sheets: await readWorkbook(input) });
    else {
      const sheets = await readWorkbook(input.data, true);
      self.postMessage({ sheets: sheets.slice(0, 1), count: sheets.length });
    }
  } catch (error) {
    self.postMessage({ error: error instanceof WorkbookLimitError ? error.message : 'invalid' });
  }
};
