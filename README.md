# openft
A modern, UX-focused open-source client for FT8/FT4 amateur radio digital modes. Built as a tech study to rethink weak-signal operating interfaces.

## Build

Requirements: a stable [Rust](https://www.rust-lang.org/tools/install) toolchain and a C compiler.

```sh
git clone --recursive https://github.com/avasconcelos/openft.git
cd openft
cargo test
```

If you cloned without `--recursive`, run `git submodule update --init`.
