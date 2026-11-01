export function notesForJson(notes: string[] | undefined): string[] {
  return (notes ?? []).slice(0, 8);
}
