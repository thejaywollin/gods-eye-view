- Add a default-off FAA TFRs layer in Infrastructure, beside the airspace
  layer: every Temporary Flight Restriction the FAA lists as in force or
  announced, each area drawn as a volume from its floor to its ceiling and
  coloured by type (VIP, security, hazards, disaster relief, space operations,
  sporting events), fainter before it starts. Clicking one opens a card with
  the NOTAM id, times, limits and reason, and a link to its FAA page. A local
  `/api/faa-tfr` proxy reads the FAA list and XNOTAM documents and caches them
  for 10 minutes; share token `09` (thejaywollin, #1940).
