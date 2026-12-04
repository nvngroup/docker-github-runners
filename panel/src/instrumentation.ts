export async function register() {
  // migra o banco e cria o primeiro admin; precisa terminar antes de o servidor atender requisições
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { bootstrap } = await import("./lib/accounts");
    await bootstrap();
  }
}
