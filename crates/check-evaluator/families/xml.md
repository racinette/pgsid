# XML

Files: `xml.rs`, `xml_*.rs`

XML payloads are the text the server stores, declaration included, or the text it printed where
only that is known. A mode tells whether text is read as a document or as content;
well-formedness does not turn on the server's encoding. Printing drops a declaration of version
1.0 or an encoding alone, and one line break after it. Values have no equality. Run the XML
constructor, context and write-input suites.
