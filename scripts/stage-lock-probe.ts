import { dlopen, ptr } from "bun:ffi";
import { readdirSync } from "node:fs";
import { basename } from "node:path";

const api = dlopen("kernel32.dll", {
  CreateFileW: {
    args: ["ptr", "u32", "u32", "ptr", "u32", "u32", "ptr"],
    returns: "u64",
  },
  CloseHandle: { args: ["u64"], returns: "i32" },
  GetLastError: { args: [], returns: "u32" },
  OpenProcess: { args: ["u32", "i32", "u32"], returns: "u64" },
  QueryFullProcessImageNameW: {
    args: ["u64", "u32", "ptr", "ptr"],
    returns: "i32",
  },
  WaitForSingleObject: { args: ["u64", "u32"], returns: "u32" },
}).symbols;
const nt = dlopen("ntdll.dll", {
  NtQueryInformationFile: {
    args: ["u64", "ptr", "ptr", "u32", "u32"],
    returns: "i32",
  },
}).symbols;

function describe(pid: number): string {
  const proc = api.OpenProcess(0x101000, 0, pid);
  if (!proc) return `${pid}/open=${api.GetLastError()}`;
  const status = api.WaitForSingleObject(proc, 0);
  const buffer = Buffer.alloc(1024);
  const size = new Uint32Array([512]);
  const ok = api.QueryFullProcessImageNameW(proc, 0, ptr(buffer), ptr(size));
  api.CloseHandle(proc);
  return [
    pid,
    ok ? basename(buffer.toString("utf16le", 0, size[0]! * 2)) : "?",
    status === 258 ? "active" : `ended:${status}`,
  ].join("/");
}

function holders(path: string): string {
  const name = Buffer.from(`${path}\0`, "utf16le");
  const h = api.CreateFileW(ptr(name), 128, 7, null, 3, 0x02000000, null);
  if (Number(h) < 0 || Number(h) > 1e12) return `open=${api.GetLastError()}`;
  const ios = new BigUint64Array(2);
  const ids = new BigUint64Array(128);
  const status = nt.NtQueryInformationFile(
    h,
    ptr(ios),
    ptr(ids),
    ids.byteLength,
    47,
  );
  api.CloseHandle(h);
  if (status) return `nt=${status}`;
  return Array.from(ids.slice(1, Number(ids[0]) + 1), (id) =>
    describe(Number(id)),
  ).join(",");
}

export function trace(
  label: string,
  root: string,
  exe: string,
  child: number,
  parent: number,
): void {
  const paths = label.startsWith("done")
    ? []
    : [exe, root, `${root}\\dist`, `${root}\\node_modules`];
  const info = paths.map((p) => `${basename(p)}=${holders(p)}`);
  if (label === "error") {
    try {
      const remaining = readdirSync(root, { recursive: true });
      info.push(`left=${remaining.length}`);
      for (const path of remaining) {
        const owner = holders(`${root}\\${path}`);
        if (owner || remaining.length <= 10) info.push(`${path}=${owner}`);
      }
    } catch {
      info.push("gone");
    }
  }
  console.error(
    "STAGELOCK",
    label,
    Date.now(),
    "self",
    process.pid,
    "child",
    child && describe(child),
    "parent",
    parent && describe(parent),
    ...info,
  );
}

export function lockDirectory(root: string): () => void {
  const buf = Buffer.from(`${root}\0`, "utf16le");
  const h = api.CreateFileW(ptr(buf), 0x80000000, 3, null, 3, 0x02000000, null);
  if (Number(h) > 1e12 || Number(h) < 0)
    throw new Error("could not lock control directory");
  return () => {
    api.CloseHandle(h);
  };
}
