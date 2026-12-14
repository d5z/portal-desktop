export interface ConfirmationPrompt {
  title: string;
  message: string;
  detail?: string;
  buttons: string[];
  checkboxLabel?: string;
}

export interface ConfirmationAnswer {
  response: number;
  checkboxChecked: boolean;
}
