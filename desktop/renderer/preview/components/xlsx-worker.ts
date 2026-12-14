import { readWorkbook, WorkbookLimitError } from '../lib/xlsx-data';
self.onmessage = async (event: MessageEvent<ArrayBuffer>) => {
  try {
    self.postMessage({ sheets: await readWorkbook(event.data) });
  } catch (error) {
    self.postMessage({ error: error instanceof WorkbookLimitError ? error.message : 'invalid' });
  }
};
