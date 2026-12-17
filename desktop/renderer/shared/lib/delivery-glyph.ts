import pdf from '../assets/delivery/pdf.svg';
import xlsx from '../assets/delivery/xlsx.svg';
import pptx from '../assets/delivery/pptx.svg';
import html from '../assets/delivery/html.svg';
import docx from '../assets/delivery/docx.svg';
import code from '../assets/delivery/code.svg';
import folder from '../assets/delivery/folder.svg';

export function deliveryGlyph(ext: string) {
  switch (ext) {
    case 'pdf':
      return pdf;
    case 'xlsx':
    case 'xls':
    case 'csv':
      return xlsx;
    case 'ppt':
    case 'pptx':
      return pptx;
    case 'htm':
    case 'html':
      return html;
    case 'doc':
    case 'docx':
      return docx;
    case 'folder':
      return folder;
    default:
      return code;
  }
}
