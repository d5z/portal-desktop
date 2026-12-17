import { marked } from 'marked';
import { markdownText } from '../../shared/components/markdown/text';

/** Older executors sometimes wrapped the actual question in a longer progress report. */
export function inputQuestion(reason: string) {
  const quotes = marked.lexer(reason).filter((token) => token.type === 'blockquote');
  const question = quotes.length === 1 ? markdownText(quotes[0].raw) : '';
  return /[?？]/.test(question) ? question : undefined;
}
