/** Erro de domínio com status HTTP; `fields` alimenta os erros por campo nos formulários. */
export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public fields?: Record<string, string>,
  ) {
    super(message);
  }
}
