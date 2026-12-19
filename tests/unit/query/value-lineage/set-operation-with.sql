WITH archived AS (
  SELECT archived_payload AS document
  FROM public.events
)
SELECT payload AS document
FROM public.events
UNION ALL
SELECT document
FROM archived;
