/** Editable PDF, PDF-compatible Illustrator and legacy Illustrator share these limits. */
export const VECTOR_IMPORT_MIB = 250;
export const VECTOR_IMPORT_ENTITIES = 500_000;

// Both lexers count coordinates too. A single stroked line takes seven tokens.
// Credit four only as each object is emitted, keeping the original budget for
// input that produces no geometry and a hard ceiling of four million tokens.
export const VECTOR_TOKENS_PER_ENTITY = 4;

export const VECTOR_SIZE_ERROR = `The file exceeds ${VECTOR_IMPORT_MIB} MiB. Split it into smaller files in the original program.`;
export const VECTOR_COUNT_ERROR = `The drawing exceeds ${VECTOR_IMPORT_ENTITIES} objects. Export fewer layers or split the drawing.`;

export function checkVectorImportSize(bytes: number): void {
  if (bytes > VECTOR_IMPORT_MIB * 1024 * 1024) throw new Error(VECTOR_SIZE_ERROR);
}
