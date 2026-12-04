/** Erro lançado pelo mock de `redirect()` (next/navigation) nos testes. */
export class RedirectError extends Error {
  constructor(public url: string) {
    super(`redirect:${url}`);
  }
}
