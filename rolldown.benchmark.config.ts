import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type RolldownPlugin } from 'rolldown';

const projectRoot = process.cwd();

const rustWasmPlugin = (): RolldownPlugin => ({
    name: 'rust-wasm-plugin',

    async resolveId(id, importer) {
        if (id.endsWith('Cargo.toml')) {
            const resolved = await this.resolve(id, importer, {
                skipSelf: true,
            });
            if (resolved) return resolved.id;
        }
        return null;
    },

    load(id) {
        if (!id.endsWith('Cargo.toml')) return null;

        const rustDir = path.dirname(id);
        console.log(`\n[Rolldown] Compiling Rust crate in: ${rustDir}...`);

        execSync('cargo build --target wasm32-unknown-unknown --release', {
            cwd: rustDir,
            stdio: 'inherit',
        });

        const cargoToml = fs.readFileSync(id, 'utf8');
        let libName = 'graph';
        const libMatch = cargoToml.match(/\[lib\][^[]*?name\s*=\s*"([^"]+)"/);
        if (libMatch) {
            libName = libMatch[1].replace(/-/g, '_');
        } else {
            const pkgMatch = cargoToml.match(/name\s*=\s*"([^"]+)"/);
            if (pkgMatch) {
                libName = pkgMatch[1].replace(/-/g, '_');
            }
        }

        const targetWasm = path.resolve(
            rustDir,
            `target/wasm32-unknown-unknown/release/lib${libName}.wasm`,
        );
        const altWasm = path.resolve(
            rustDir,
            `target/wasm32-unknown-unknown/release/${libName}.wasm`,
        );

        const wasmPath = fs.existsSync(targetWasm)
            ? targetWasm
            : fs.existsSync(altWasm)
              ? altWasm
              : '';

        if (!wasmPath) {
            throw new Error(
                `WASM file not found. Expected lib${libName}.wasm or ${libName}.wasm`,
            );
        }

        try {
            execSync('wasm-opt --version', { stdio: 'ignore' });
            console.log('[Rolldown] Optimizing WASM with wasm-opt...');
            execSync(
                `wasm-opt --all-features -O3 "${wasmPath}" -o "${wasmPath}"`,
                { stdio: 'inherit' },
            );
        } catch {}

        const wasmBuffer = fs.readFileSync(wasmPath);
        const base64 = wasmBuffer.toString('base64');
        console.log(
            `[Rolldown] Rust compiled. WASM: ${(wasmBuffer.length / 1024).toFixed(2)} KB\n`,
        );

        return `export default ${JSON.stringify(base64)};`;
    },
});

export default defineConfig({
    input: 'benchmark/index.ts',
    platform: 'node',
    resolve: {
        alias: {
            '@logic-arrows': path.resolve(projectRoot, 'logic-arrows/src'),
        },
    },
    transform: {
        define: {
            __CURRENT_VERSION__: JSON.stringify('benchmark'),
            __DEBUG__: JSON.stringify(false),
        },
    },
    plugins: [rustWasmPlugin()],
    output: {
        file: 'dist/benchmark/runner.cjs',
        format: 'cjs',
        minify: false,
        banner: [
            "if (typeof globalThis.Image === 'undefined') globalThis.Image = class Image {};",
            "if (typeof globalThis.location === 'undefined') globalThis.location = { pathname: '/map' };",
            "if (typeof globalThis.requestAnimationFrame === 'undefined') globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 16);",
            "if (typeof globalThis.cancelAnimationFrame === 'undefined') globalThis.cancelAnimationFrame = (id) => clearTimeout(id);",
        ].join('\n'),
    },
});
