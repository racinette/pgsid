// The text of a vector's sent bytes, or no answer where they are no vector's. The bytes carry each
// lexeme in the client's encoding, already in the server's order, so no encoding of the server's
// and no limit it counts in its own bytes is read.
pub fn tsvector_sent_to_text(input: ByteaValue) -> TextValue {
    let flavor = receive_flavor(input.clone());
    if let ByteaValue::Error(error) = input {
        return TextValue::Error(error);
    };
    if input == ByteaValue::Null {
        return TextValue::Null;
    };
    if let ByteaValue::Value(data) = input {
        let mut message = receive_take(receive_buffer(data), 4);
        if message.failed {
            return text_unresolved(0);
        };
        let count = receive_signed(&message, 4);
        let mut lexemes: Vec<TsvectorLexeme> = Vec::new();
        let mut read: i64 = 0i64;
        while read < count {
            let received = receive_string(message, true, true);
            let mut lexeme = String::new();
            let mut known = false;
            let received_text = received.text;
            if let TextValue::Value(value) = received_text {
                lexeme = value;
                known = true;
            };
            message = receive_take(received.message, 2);
            if known == false || message.failed {
                return text_unresolved(0);
            };
            let mut left = receive_unsigned(&message, 2);
            let mut positions: Vec<TsvectorPosition> = Vec::new();
            while left > 0i64 {
                message = receive_take(message, 2);
                if message.failed {
                    return text_unresolved(0);
                };
                let word = receive_unsigned(&message, 2) as i32;
                positions.push(TsvectorPosition { position: word % 16384, weight: word / 16384 });
                left = left - 1i64;
            }
            lexemes.push(TsvectorLexeme { text: lexeme, positions: positions });
            read = read + 1i64;
        }
        if count < 0i64 || receive_unread(&message, true) {
            return text_unresolved(0);
        };
        return tsvector_to_text(TsvectorValue::Value(TsvectorPayload { lexemes: lexemes, native_bytes: -1 }));
    };
    text_unresolved(flavor)
}

// The text of a query's sent bytes, as a vector's.
pub fn tsquery_sent_to_text(input: ByteaValue) -> TextValue {
    tsquery_sent_written(input, false)
}

// The text of a query's sent bytes that reads back as the same tree.
pub fn tsquery_sent_to_input_text(input: ByteaValue) -> TextValue {
    tsquery_sent_written(input, true)
}

fn tsquery_sent_written(input: ByteaValue, grouped: bool) -> TextValue {
    let flavor = receive_flavor(input.clone());
    if let ByteaValue::Error(error) = input {
        return TextValue::Error(error);
    };
    if input == ByteaValue::Null {
        return TextValue::Null;
    };
    if let ByteaValue::Value(data) = input {
        let mut message = receive_take(receive_buffer(data), 4);
        if message.failed {
            return text_unresolved(0);
        };
        let count = receive_unsigned(&message, 4);
        let mut items: Vec<ReceivedQueryItem> = Vec::new();
        let mut read: i64 = 0i64;
        while read < count {
            message = receive_take(message, 2);
            if message.failed {
                return text_unresolved(0);
            };
            let head = receive_unsigned(&message, 2) as i32;
            let kind = head / 256;
            let detail = head % 256;
            if kind == 1 {
                message = receive_take(message, 1);
                if message.failed {
                    return text_unresolved(0);
                };
                let prefix = receive_unsigned(&message, 1) != 0i64;
                let received = receive_string(message, true, true);
                let mut operand = String::new();
                let mut known = false;
                let received_text = received.text;
                if let TextValue::Value(value) = received_text {
                    operand = value;
                    known = true;
                };
                message = received.message;
                if known == false {
                    return text_unresolved(0);
                };
                items.push(ReceivedQueryItem { operand: true, text: operand, weight: detail, prefix: prefix, operator: 0, distance: 0, left: 0 });
            } else {
                if kind != 2 || detail < 1 || detail > 4 {
                    return text_unresolved(0);
                };
                let mut distance: i32 = 0;
                if detail == 4 {
                    message = receive_take(message, 2);
                    if message.failed {
                        return text_unresolved(0);
                    };
                    distance = receive_signed(&message, 2) as i32;
                };
                items.push(ReceivedQueryItem { operand: false, text: String::new(), weight: 0, prefix: false, operator: detail, distance: distance, left: 0 });
            };
            read = read + 1i64;
        }
        if receive_unread(&message, true) {
            return text_unresolved(0);
        };
        if items.len() == 0 {
            return TextValue::Value(String::new());
        };
        // How many items each one's tree takes, from the last item back: an operator's right operand
        // follows it, and a binary one's left operand follows that.
        let mut sizes: Vec<usize> = Vec::new();
        let mut placed: usize = 0;
        while placed < items.len() {
            sizes.push(1);
            placed += 1;
        }
        let mut index = items.len();
        while index > 0 {
            index = index - 1;
            let item = items[index].clone();
            if item.operand == false {
                if index + 1 >= items.len() {
                    return text_unresolved(0);
                };
                let mut size = 1 + sizes[index + 1];
                if item.operator != 1 {
                    if index + size >= items.len() {
                        return text_unresolved(0);
                    };
                    items[index] = ReceivedQueryItem { operand: false, text: item.text, weight: 0, prefix: false, operator: item.operator, distance: item.distance, left: size };
                    size = size + sizes[index + size];
                };
                sizes[index] = size;
            };
        }
        if sizes[0] != items.len() {
            return text_unresolved(0);
        };
        let query = ReceivedQuery { items: items };
        return tsquery_written(TsqueryValue::Value(receive_query_tree(&query, -1)), grouped);
    };
    text_unresolved(flavor)
}
