import { expect, test } from "@playwright/test";
import { constants } from "node:fs";
import { dirname } from "node:path";
import { findInstalledOllama } from "../../src/main/services/installed-ollama-cli";

const app = "/Applications/Ollama.app/Contents/Resources/ollama";
const brew = "/opt/homebrew/bin/ollama";
const keg = "/opt/homebrew/Cellar/ollama/0.40.19_1/libexec/ollama";

function install(
  links: Record<string, string>,
  overrides: Partial<
    Record<string, { mode?: number; uid?: number; gid?: number; directory?: boolean }>
  > = {},
  executable = true,
) {
  const probed: string[] = [];
  const checked: string[] = [];
  const files = {
    async realpath(path: string) {
      probed.push(path);
      if (!links[path]) throw new Error("not installed");
      return links[path];
    },
    async lstat(path: string) {
      const entry = overrides[path];
      const file = !entry?.directory && Object.values(links).includes(path);
      return {
        mode: entry?.mode ?? 0o755,
        uid: entry?.uid ?? 0,
        gid: entry?.gid ?? 0,
        isFile: () => file,
        isDirectory: () => !file,
      };
    },
    async access(path: string, mode: number) {
      expect(mode).toBe(constants.X_OK);
      checked.push(path);
      if (!executable) throw new Error("not executable");
    },
  };
  return { files, checked, probed };
}

test("prefers the application CLI and accepts the exact CLI of the linked Homebrew keg", async () => {
  const official = install(
    { [app]: app, [brew]: keg },
    { [app]: { uid: 501 }, "/Applications": { mode: 0o775, gid: 80 } },
  );
  expect(await findInstalledOllama("darwin", official.files, 501)).toBe(app);
  expect(official.probed).toEqual([app]);
  for (const [entry, canonical] of [
    [brew, keg],
    ["/usr/local/bin/ollama", "/usr/local/Cellar/ollama/0.28.1/bin/ollama"],
  ]) {
    const { files, checked } = install(
      { [entry]: canonical },
      { [canonical]: { uid: 501 }, [dirname(entry)]: { mode: 0o775, uid: 501, gid: 80 } },
    );
    expect(await findInstalledOllama("darwin", files, 501)).toBe(canonical);
    expect(checked).toEqual([canonical]);
  }
});

test("does not trust a shim, a different app, another keg or an unexpected keg layout", async () => {
  for (const target of [
    "/Users/owner/bin/ollama",
    "/Applications/Other.app/Contents/Resources/ollama",
    "/opt/homebrew/Cellar/python/3.12/bin/ollama",
    "/usr/local/Cellar/ollama/0.40.19/libexec/ollama",
    "/opt/homebrew/Cellar/ollama/0.40.19/share/scripts/ollama",
    "/opt/homebrew/Cellar/ollama/custom/bin/ollama",
    brew,
  ]) {
    const { files, checked } = install({ [app]: target, [brew]: target });
    expect(await findInstalledOllama("darwin", files, 501)).toBeUndefined();
    expect(checked).toEqual([]);
  }
});

test("rejects unsafe files, ancestors, owners and executable permissions", async () => {
  for (const overrides of [
    { [keg]: { directory: true } },
    { [keg]: { mode: 0o777 } },
    { "/opt/homebrew/Cellar": { mode: 0o777 } },
    { "/opt/homebrew/bin": { mode: 0o777 } },
    { "/opt/homebrew": { mode: 0o775, gid: 20 } },
    { [keg]: { uid: 502 } },
  ]) {
    const { files } = install({ [brew]: keg }, overrides);
    expect(await findInstalledOllama("darwin", files, 501)).toBeUndefined();
  }
  const noExec = install({ [app]: app }, {}, false);
  expect(await findInstalledOllama("darwin", noExec.files, 501)).toBeUndefined();
  expect(noExec.checked).toEqual([app]);
});

test("Linux only trusts canonical system installs; unsupported platforms do not probe", async () => {
  const local = "/usr/local/bin/ollama";
  const system = "/usr/bin/ollama";
  const { files, probed } = install({ [local]: "/tmp/ollama", [system]: system });
  expect(await findInstalledOllama("linux", files, 501)).toBe(system);
  expect(probed).toEqual([local, system]);
  expect(await findInstalledOllama("linux", install({ [local]: local }).files, 501)).toBe(local);
  const userOwned = install({ [local]: local }, { [local]: { uid: 501 } });
  expect(await findInstalledOllama("linux", userOwned.files, 501)).toBeUndefined();
  const unsupported = install({ [local]: local });
  expect(await findInstalledOllama("win32", unsupported.files)).toBeUndefined();
  expect(unsupported.probed).toEqual([]);
});
