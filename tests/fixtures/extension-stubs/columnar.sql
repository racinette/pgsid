-- A method of storing tables, with an operator class that takes options over a method of the server's own.
CREATE FUNCTION columnar_handler(internal) RETURNS table_am_handler LANGUAGE internal AS 'heap_tableam_handler';
CREATE ACCESS METHOD columnar TYPE TABLE HANDLER columnar_handler;

CREATE FUNCTION sketch_compare(text, text) RETURNS integer LANGUAGE sql IMMUTABLE STRICT AS 'SELECT 0';
CREATE OPERATOR CLASS sketch_ops FOR TYPE text USING btree AS FUNCTION 1 sketch_compare(text, text);
