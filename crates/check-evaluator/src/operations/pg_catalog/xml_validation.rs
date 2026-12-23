#[derive(Clone, Copy)]
struct XmlPrologue {
    next: usize,
    valid: bool,
}

// Where what follows a declaration's comments and processing instructions begins, a DOCTYPE if any.
fn xml_prologue_end(source: &XmlSource, start: usize) -> XmlPrologue {
    let mut cursor = start;
    let mut scanning = true;
    while scanning {
        cursor = xml_skip_space(source, cursor);
        if xml_at(source, cursor, "<!--") {
            let comment = xml_comment(source, cursor);
            if comment.valid == false {
                return XmlPrologue { next: cursor, valid: false };
            }
            cursor = comment.next;
        } else if xml_at(source, cursor, "<?") {
            let instruction = xml_processing_instruction(source, cursor);
            if instruction.valid == false {
                return XmlPrologue { next: cursor, valid: false };
            }
            cursor = instruction.next;
        } else {
            scanning = false;
        };
    }
    XmlPrologue { next: cursor, valid: true }
}

fn xml_lower_name(name: &str) -> String {
    let characters: Vec<char> = name.chars().collect();
    let mut lower = String::new();
    let mut index: usize = 0;
    while index < characters.len() {
        lower.push(characters[index].to_ascii_lowercase());
        index += 1;
    }
    lower
}

// Whether libxml2 knows an encoding's name in every version and build, in any case of its letters. It
// has other names from iconv, or from a table of its own that a build may leave out.
fn xml_library_encoding(name: &str) -> bool {
    let lower = xml_lower_name(name);
    let known = lower.as_str();
    known == "utf-8"
        || known == "utf8"
        || known == "utf-16"
        || known == "utf16"
        || known == "utf-16le"
        || known == "utf-16be"
        || known == "iso-8859-1"
        || known == "iso-latin-1"
        || known == "ascii"
        || known == "us-ascii"
}

// Whether a text begins with a byte order mark.
fn xml_marked(source: &XmlSource) -> bool {
    source.characters.len() > 0 && source.characters[0] == '\u{feff}'
}

// The encoding a text's declaration names, or the empty text.
fn xml_declared_encoding(source: &XmlSource, beginning: usize, document: bool) -> String {
    let declaration = xml_parse_declaration(source, beginning, document);
    if declaration.valid == false || declaration.next == beginning {
        return String::new();
    }
    let version = xml_declaration_value(source, xml_skip_space(source, beginning + 5), "version");
    let position = xml_skip_space(source, version.next);
    if xml_at(source, position, "encoding") == false {
        return String::new();
    }
    let encoding = xml_declaration_value(source, position, "encoding");
    xml_source_range(source, encoding.value)
}

// Whether the server's XML library decides if a text that is otherwise well formed is. libxml2 is given
// a document whole, and content that has a DOCTYPE. Before version 2.10 it refuses a byte order mark
// before one, and before 2.12 an encoding it does not know, although the text is already converted. The
// server reads the declaration of any other content itself, and takes any name; a mark is text there.
fn xml_library_decides(input: &str, document: bool) -> bool {
    let source = XmlSource {
        characters: input.chars().collect(),
    };
    if document && xml_marked(&source) {
        return true;
    }
    let name = xml_declared_encoding(&source, 0, document);
    if name.as_str() == "" || xml_library_encoding(name.as_str()) {
        return false;
    }
    if document {
        return true;
    }
    let declaration = xml_parse_declaration(&source, 0, document);
    let prologue = xml_prologue_end(&source, declaration.next);
    prologue.valid && xml_at(&source, prologue.next, "<!DOCTYPE")
}

// Whether the server's XML library decides which encoding XPath reads a document in. The server takes
// away a declaration that begins the text, but none after a byte order mark; before version 2.12
// libxml2 follows the encoding such a one names, and from then on the mark.
fn xml_query_library_decides(input: &str) -> bool {
    let source = XmlSource {
        characters: input.chars().collect(),
    };
    if xml_marked(&source) == false {
        return false;
    }
    let name = xml_declared_encoding(&source, 1, true);
    if name.as_str() == "" {
        return false;
    }
    let lower = xml_lower_name(name.as_str());
    lower.as_str() != "utf-8" && lower.as_str() != "utf8"
}

fn xml_well_formed_policy(input: &str, document: bool, query: bool) -> bool {
    let source = XmlSource {
        characters: input.chars().collect(),
    };
    let mut beginning: usize = 0;
    if document && xml_marked(&source) {
        beginning = 1;
    }
    let mut declaration = xml_parse_declaration(&source, beginning, document);
    if declaration.valid == false {
        return false;
    }
    let prologue = xml_prologue_end(&source, declaration.next);
    if prologue.valid == false {
        return false;
    }
    let cursor = prologue.next;
    let mut arena = xml_new_arena(input, declaration.standalone);
    let mut mode = document;
    let mut start = declaration.next;
    if xml_at(&source, cursor, "<!DOCTYPE") {
        if mode == false {
            declaration = xml_parse_declaration(&source, beginning, true);
            if declaration.valid == false {
                return false;
            }
        }
        mode = true;
        let doctype = xml_read_doctype(input, cursor, declaration.standalone);
        if doctype.state.flags.valid == false {
            return false;
        }
        arena = doctype.state;
        start = doctype.next;
    }
    let markup = xml_markup_policy(&source, start, mode, &arena, 0, 0, xml_new_entity_cache(),query);
    markup.valid
}

fn xml_well_formed(input: &str, document: bool) -> bool { xml_well_formed_policy(input,document,false) }

fn xml_query_well_formed(input: &str) -> bool {
    if xml_well_formed_policy(input,true,true) == false { return false; };
    let source = XmlSource { characters: input.chars().collect() };
    xml_query_stream_valid(&source)
}
