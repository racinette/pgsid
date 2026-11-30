pub fn sql__pg_catalog__gin_cmp_tslexeme__1b7b(left: TextValue, right: TextValue, memcmp_musl: bool, sign_only: bool) -> Int4Value {
    text_binary_compare(left, right, false, memcmp_musl || sign_only)
}

pub fn sql__pg_catalog__gin_compare_jsonb__izgy(left: TextValue, right: TextValue, memcmp_musl: bool, sign_only: bool) -> Int4Value {
    text_binary_compare(left, right, false, memcmp_musl || sign_only)
}
