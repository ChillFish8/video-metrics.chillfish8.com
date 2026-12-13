#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${repo_root}"

export PATH="${HOME}/.cargo/bin:${PATH}"

if ! command -v rustup >/dev/null 2>&1; then
    curl https://sh.rustup.rs -sSf | sh -s -- -y --profile minimal --default-toolchain stable
fi

rustup target add wasm32-unknown-unknown

if ! command -v wasm-pack >/dev/null 2>&1; then
    if ! curl https://drager.github.io/wasm-pack/installer/init.sh -sSf | sh; then
        cargo install --locked wasm-pack
    fi
fi

wasm-pack build crates/metrics-wasm --target web --release --out-dir ../../web/src/lib/wasm/pkg

npm --prefix web ci
npm --prefix web run build
