default:
    @just --list

setup:
    rustup target add wasm32-unknown-unknown
    command -v wasm-pack >/dev/null 2>&1 || cargo install --locked wasm-pack
    npm --prefix web ci

rust-fmt:
    cargo +nightly fmt --all

rust-fmt-check:
    cargo +nightly fmt --all -- --check

rust-clippy:
    cargo clippy --workspace --all-targets -- -D warnings
    cargo clippy --workspace --target wasm32-unknown-unknown -- -D warnings

rust-test:
    cargo test --workspace

wasm-dev:
    wasm-pack build crates/metrics-wasm --target web --dev --out-dir ../../web/src/lib/wasm/pkg

wasm-build:
    wasm-pack build crates/metrics-wasm --target web --release --out-dir ../../web/src/lib/wasm/pkg

web-install:
    npm --prefix web ci

web-fmt:
    npm --prefix web run format

web-fmt-check:
    npm --prefix web run format:check

web-check:
    npm --prefix web run check

web-test:
    npm --prefix web run test

web-build:
    npm --prefix web run build

dev: wasm-dev
    npm --prefix web run dev

build: wasm-build web-build

check: rust-fmt-check rust-clippy rust-test wasm-build web-fmt-check web-check web-test web-build
