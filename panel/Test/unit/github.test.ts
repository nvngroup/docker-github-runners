import { beforeEach, describe, expect, test } from "bun:test";
import { listGithubRunners } from "@/lib/github";
import { fakeGithub } from "../support/fake-github";

const runner = (name: string, busy = false) => ({ name, status: "online" as const, busy });

describe("listGithubRunners", () => {
  beforeEach(() => fakeGithub.reset());

  test("monta o endpoint conforme o escopo (repo, org, enterprise e GHES)", async () => {
    await listGithubRunners({ scope: "repo", repoUrl: "https://github.com/acme/app" }, "t");
    await listGithubRunners({ scope: "org", orgName: "acme" }, "t");
    await listGithubRunners({ scope: "ent", enterpriseName: "big co" }, "t");
    await listGithubRunners({ scope: "repo", repoUrl: "https://ghe.local/acme/app" }, "t");
    expect(fakeGithub.calls.map((c) => c.url.split("?")[0])).toEqual([
      "https://api.github.com/repos/acme/app/actions/runners",
      "https://api.github.com/orgs/acme/actions/runners",
      "https://api.github.com/enterprises/big%20co/actions/runners",
      "https://ghe.local/api/v3/repos/acme/app/actions/runners",
    ]);
  });

  test("pagina até trazer todos os runners", async () => {
    fakeGithub.runners = Array.from({ length: 150 }, (_, i) => runner(`r-${i}`, i === 149));
    const all = await listGithubRunners({ scope: "org", orgName: "acme" }, "t");
    expect(all.size).toBe(150);
    expect(all.get("r-149")?.busy).toBe(true);
    expect(fakeGithub.calls).toHaveLength(2);
  });

  test("cache curto por alvo + token: consultas seguidas não chamam o GitHub de novo", async () => {
    fakeGithub.runners = [runner("a")];
    const org = { scope: "org", orgName: "acme" } as const;
    await listGithubRunners(org, "t1");
    await listGithubRunners(org, "t1");
    expect(fakeGithub.calls).toHaveLength(1);
    await listGithubRunners(org, "t2"); // outro token = outra visão (permissões diferentes)
    expect(fakeGithub.calls).toHaveLength(2);
  });

  test("erro do GitHub rejeita, e a falha também fica em cache", async () => {
    fakeGithub.status = 403;
    const org = { scope: "org", orgName: "acme" } as const;
    await expect(listGithubRunners(org, "t")).rejects.toThrow("GitHub respondeu 403");
    await expect(listGithubRunners(org, "t")).rejects.toThrow();
    expect(fakeGithub.calls).toHaveLength(1);
  });
});
