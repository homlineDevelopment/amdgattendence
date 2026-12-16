/** An error shown to the user as JSON: { "error": "..." }. Business and validation errors are 400, as in the Rust API. */
export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

/** Throws a 400 with this message (the same role as `bail!` in the Rust code). */
export function bail(message: string): never {
  throw new ApiError(400, message);
}
