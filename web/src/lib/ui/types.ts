export type Tone = 'neutral' | 'ok' | 'warn' | 'danger' | 'info' | 'accent';

export type SelectOption<Value extends string = string> = {
  value: Value;
  label: string;
  description?: string;
  disabled?: boolean;
};

export type TabItem<Value extends string = string> = {
  value: Value;
  label: string;
};

export type FilterOption<Value extends string = string> = {
  value: Value;
  label: string;
  count?: number;
  title?: string;
};
