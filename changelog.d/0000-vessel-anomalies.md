- Add a Vessel Anomalies layer (Events, off by default) inferred from the
  AISStream feed Vessels already reads: position jumps no ship could make,
  positions deep on land, ships stacked on one spot or in a circle (GNSS
  spoofing signatures), dark gaps with where the ship reappeared, and invalid
  or shared MMSIs. Each carries a confidence level, coverage holes far from
  shore receivers read low, and the card says plainly it is an inference, not
  proof; its action selects the ship in Vessels (Jay Wollin).
