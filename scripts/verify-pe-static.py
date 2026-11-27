from __future__ import annotations

import pathlib
import struct
import sys


def read_pe_imports(path: pathlib.Path) -> list[str]:
    data = path.read_bytes()
    pe_off = struct.unpack_from("<I", data, 0x3C)[0]
    if data[pe_off : pe_off + 4] != b"PE\x00\x00":
        raise ValueError("Invalid PE header")
    num_sections = struct.unpack_from("<H", data, pe_off + 6)[0]
    opt_size = struct.unpack_from("<H", data, pe_off + 20)[0]
    opt_off = pe_off + 24
    magic = struct.unpack_from("<H", data, opt_off)[0]
    if magic != 0x20B:
        raise ValueError(f"Expected PE32+ x64 binary, got {hex(magic)}")
    imp_rva, imp_size = struct.unpack_from("<II", data, opt_off + 120)
    sec_off = opt_off + opt_size
    sections = []
    for i in range(num_sections):
        s = sec_off + i * 40
        vsize, vaddr, rsize, rptr = struct.unpack_from("<IIII", data, s + 8)
        sections.append((vaddr, max(vsize, rsize), rptr))

    def rva_to_off(rva: int) -> int:
        for va, sz, rp in sections:
            if va <= rva < va + sz:
                return rp + (rva - va)
        raise ValueError(f"Unmapped RVA {hex(rva)}")

    dlls: list[str] = []
    if imp_rva and imp_size:
        cur = rva_to_off(imp_rva)
        while True:
            _, _, _, name_rva, first_thunk = struct.unpack_from("<IIIII", data, cur)
            if name_rva == 0 and first_thunk == 0:
                break
            noff = rva_to_off(name_rva)
            end = data.index(b"\x00", noff)
            dlls.append(data[noff:end].decode("ascii", errors="replace"))
            cur += 20
    return dlls


def main() -> int:
    target = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else "cli/target/release/pond.exe")
    dlls = read_pe_imports(target)
    print("PE_IMPORTS:", ", ".join(dlls))
    bad = [d for d in dlls if any(tok in d.lower() for tok in ("vcruntime", "msvcp", "ucrtbase"))]
    if bad:
        print(f"ERROR: unexpected dynamic MSVC runtime dependency: {bad}", file=sys.stderr)
        return 1
    print("OK: zero dynamic VC++ runtime dependencies.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
