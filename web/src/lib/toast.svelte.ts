export type ToastTone = 'info' | 'ok' | 'error';

class ToastState {
  message: string | null = $state(null);
  tone: ToastTone = $state('info');
  seq = $state(0);

  show(message: string, tone: ToastTone = 'info'): void {
    this.message = message;
    this.tone = tone;
    this.seq += 1;
  }

  ok(message: string): void {
    this.show(message, 'ok');
  }

  error(message: string): void {
    this.show(message, 'error');
  }

  info(message: string): void {
    this.show(message, 'info');
  }

  dismiss(): void {
    this.message = null;
  }
}

export const toast = new ToastState();
