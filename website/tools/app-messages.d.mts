/** Types for website/tools/app-messages.mjs (used by src/libs/core/appMessages.test.ts). */
export function earliestMessageDate(now?: number): string;
export const MAX_MESSAGES: number;
export function compareVersions(a: string, b: string): -1 | 0 | 1 | null;
export function isValidDate(raw: unknown): boolean;
export function validateAppMessages(
  data: unknown,
  today: string,
): { problems: string[]; messages: Record<string, unknown>[]; expired: string[] };
