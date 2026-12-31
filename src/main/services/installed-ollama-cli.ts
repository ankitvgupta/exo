import { constants, promises as fs, type Stats } from "node:fs";
import { dirname } from "node:path";

const appCli = "/Applications/Ollama.app/Contents/Resources/ollama";
const brewPrefixes = ["/opt/homebrew", "/usr/local"];
const linuxClis = ["/usr/local/bin/ollama", "/usr/bin/ollama"];

type InstallFiles = {
  realpath(path: string): Promise<string>;
  lstat(path: string): Promise<Pick<Stats, "mode" | "uid" | "gid" | "isFile" | "isDirectory">>;
  access(path: string, mode: number): Promise<void>;
};

/** Trust the OS administrator and, on macOS, the current user's app/Homebrew
 * installation and admin group. Path and permission checks are not signature
 * verification or protection from another process running as that user. */
export async function findInstalledOllama(
  platform = process.platform,
  files: InstallFiles = fs,
  uid = process.geteuid?.(),
): Promise<string | undefined> {
  const candidates =
    platform === "darwin"
      ? [appCli, ...brewPrefixes.map((prefix) => `${prefix}/bin/ollama`)]
      : platform === "linux"
        ? linuxClis
        : [];
  for (const candidate of candidates) {
    try {
      const target = await files.realpath(candidate);
      if (platform === "darwin" && candidate !== appCli) {
        const keg = `${dirname(dirname(candidate))}/Cellar/ollama/`;
        if (
          !target.startsWith(keg) ||
          !/^\d+(?:\.\d+){1,3}(?:_\d+)?\/(?:bin|libexec)\/ollama$/.test(target.slice(keg.length))
        ) {
          continue;
        }
      } else if (target !== candidate) {
        continue;
      }

      // Check both the entry point's directories and the actual execution path.
      const directories = new Set<string>();
      for (const path of [candidate, target]) {
        let dir = dirname(path);
        while (!directories.has(dir)) {
          directories.add(dir);
          dir = dirname(dir);
        }
      }
      let trusted = true;
      for (const path of [target, ...directories]) {
        const s = await files.lstat(path);
        const trustedOwner = s.uid === 0 || (platform === "darwin" && s.uid === uid);
        const trustedGroup = s.gid === 0 || (platform === "darwin" && s.gid === 80);
        if (
          !(path === target ? s.isFile() : s.isDirectory()) ||
          !trustedOwner ||
          (s.mode & 0o002) !== 0 ||
          ((s.mode & 0o020) !== 0 && !trustedGroup)
        ) {
          trusted = false;
          break;
        }
      }
      if (!trusted) continue;
      await files.access(target, constants.X_OK);
      return target;
    } catch {
      // Missing, inaccessible, or replaced while walking. Try the next fixed install.
    }
  }
  return undefined;
}
