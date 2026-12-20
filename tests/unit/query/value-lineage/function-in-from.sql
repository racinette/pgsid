SELECT element AS document
FROM public.events,
  jsonb_array_elements(payload) AS elements(element);
