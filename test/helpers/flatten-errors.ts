export function flattenErrors(error: Error): string[] {
  if (error instanceof AggregateError) {
    return error.errors.flatMap((nested) =>
      nested instanceof Error ? flattenErrors(nested) : [String(nested)],
    );
  }
  return [String(error)];
}
