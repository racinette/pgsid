use std::{env, path::PathBuf};

fn main() {
    println!("cargo:rerun-if-changed=../../vendor/postgresql-timezone/tzdata.zi");
    println!("cargo:rerun-if-changed=../../vendor/postgresql-timezone/Default");
    let root = PathBuf::from(env::var_os("CARGO_MANIFEST_DIR").unwrap()).join("../..");
    let output = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    println!("cargo:rerun-if-changed=../../vendor/postgresql-unicode");
    pgsid_check_unicode_data::generate(
        &root.join("vendor/postgresql-unicode"),
        &output.join("unicode-tables.rs"),
    );
    pgsid_check_timezone_data::generate(
        &root.join("vendor/postgresql-timezone/tzdata.zi"),
        &output.join("timezone-tables.rs"),
    );
}
