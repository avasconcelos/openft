use std::path::PathBuf;

fn main() {
    let manifest = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap());
    let ft8 = manifest.join("../../vendor/ft8_lib");
    if !ft8.join("ft8/decode.c").exists() {
        panic!("vendor/ft8_lib is empty: run `git submodule update --init`");
    }

    let sources = [
        "ft8/constants.c",
        "ft8/crc.c",
        "ft8/decode.c",
        "ft8/encode.c",
        "ft8/ldpc.c",
        "ft8/message.c",
        "ft8/text.c",
        "fft/kiss_fft.c",
        "fft/kiss_fftr.c",
        "common/monitor.c",
    ];

    let mut build = cc::Build::new();
    build
        .include(&ft8)
        .include(manifest.join("csrc"))
        .file(manifest.join("csrc/shim.c"))
        .warnings(false);
    for src in sources {
        build.file(ft8.join(src));
    }
    let prelude = manifest.join("csrc/prelude.h");
    if build.get_compiler().is_like_msvc() {
        build.flag(format!("/FI{}", prelude.display()));
    } else {
        build
            .flag("-include")
            .flag(prelude.to_str().expect("non-UTF-8 path"))
            .define("HAVE_STPCPY", None)
            .std("c99")
            .define("_POSIX_C_SOURCE", "200809L");
    }
    build.compile("ft8");

    println!("cargo:rerun-if-changed=csrc");
    println!("cargo:rerun-if-changed=build.rs");
}
