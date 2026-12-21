fn bytea_utf8_character(output: Vec<u8>, character: char) -> Vec<u8> {
    let code = character as i32;
    let mut result = output;
    if code < 128 {
        result.push(code as u8);
    } else if code < 2048 {
        result.push((192 + code / 64) as u8);
        result.push((128 + code % 64) as u8);
    } else if code < 65536 {
        result.push((224 + code / 4096) as u8);
        result.push((128 + code / 64 % 64) as u8);
        result.push((128 + code % 64) as u8);
    } else {
        result.push((240 + code / 262144) as u8);
        result.push((128 + code / 4096 % 64) as u8);
        result.push((128 + code / 64 % 64) as u8);
        result.push((128 + code % 64) as u8);
    }
    result
}
