WITH RECURSIVE documents AS (
  SELECT payload AS document
  FROM public.events
  UNION ALL
  SELECT document -> 'parent' AS document
  FROM documents
  WHERE document ? 'parent'
)
SELECT document
FROM documents;
