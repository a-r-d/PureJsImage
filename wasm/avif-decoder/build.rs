use std::{env, path::PathBuf, process::Command};

fn main() {
    println!("cargo:rerun-if-changed=coefficient-tables.ts");
    println!("cargo:rerun-if-changed=../../src/codecs/av1-palette-cdfs.ts");
    println!("cargo:rerun-if-changed=../../src/codecs/av1-quant.ts");
    println!("cargo:rerun-if-changed=../../src/accelerator-entries/wasm-avif-tiles.ts");
    println!("cargo:rerun-if-changed=../../src/codecs/av1-coeff-q0.ts");
    println!("cargo:rerun-if-changed=../../src/codecs/av1-coeff-q1-q3.ts");
    println!("cargo:rerun-if-changed=../../src/codecs/av1-coeff-q2.ts");
    let output = PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("coefficient_tables.rs");
    assert!(
        Command::new("node")
            .arg("coefficient-tables.ts")
            .arg(output)
            .status()
            .expect("Node.js is required to build the AVIF tables")
            .success()
    );
}
