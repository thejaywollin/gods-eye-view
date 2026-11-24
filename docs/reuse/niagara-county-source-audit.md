# Adaptive Reuse Finder — Phase 0 source audit: Niagara County, NY (FIPS 36063)

Checked 2026-11-24 by querying each endpoint directly. "Bbox" counts use the
envelope −79.08, 43.05 → −78.46, 43.38, which also clips the edge of Erie County;
"county" counts filter on a county field and are exact.

## Headline findings

1. **The statewide public parcel layer does not include Niagara County.** NYS
   `NYS_Tax_Parcels_Public` covers 38 counties (Erie yes, Niagara no). The county's
   own ArcGIS server is the parcel source.
2. **The county parcel layer is rich but thin on buildings.** It has 94,318 parcels
   with owner, class, zoning code, last sale and assessment. But year built,
   living area, grade and condition are filled for **only 40 of 6,568** commercial,
   industrial, community-service and public-service parcels (they are residential
   inventory fields). Building size and height therefore have to come from FEMA
   USA Structures footprints.
3. **Five years of assessment history join exactly.** The state assessment-roll
   dataset has 2021–2025 for Niagara and matches the county layer on
   `SWIS + print key`. Example: 1633 Maple Ave, Niagara Falls (class 710)
   fell from $310,000 to $164,500 assessed in 2024, the kind of distress signal
   the score is meant to catch.
4. **The historic signal is strong.** The state historic preservation office's
   inventory has **2,163** Niagara buildings Listed (1,206) or Eligible (957),
   plus 1,309 Undetermined. The state historic credit tract layer was updated April 2026.
5. **Incentive geography is current.** HUD publishes the new Opportunity Zone 2.0
   designations: **13 designated tracts** in Niagara (22 eligible).
6. **Zoning codes exist, but their meaning doesn't.** The county parcels carry
   `ZoneCode` for 4,808 non-residential parcels, almost all in Niagara Falls,
   Lockport, North Tonawanda and the Town of Niagara. Turning a code (e.g. `D1-C`)
   into "residential conversion allowed?" needs each municipality's ordinance.
   Beware: ArcGIS searches for "Niagara Falls zoning" return **Niagara Falls,
   Ontario** layers.

## Source inventory

| # | Signal | Source / endpoint | Status | Niagara coverage | Join | Notes |
|---|---|---|---|---|---|---|
| 1 | Parcels (base) | Niagara County `PublicViewer/Public_Viewer/FeatureServer/4` — `https://gis.niagaracounty.gov/server/rest/services/PublicViewer/Public_Viewer/FeatureServer/4` | ✅ live, keyless, ArcGIS 11.5, 2,000 rows/page | 94,318 parcels; 6,568 in classes 4xx/6xx/7xx/8xx | `SwisCode` + `PrintKey`; also `SBL` | Fields: owner, mailing address, `PropClsite`, `ZoneCode`, `SaleDate/SalePrice`, `TotAssess`, `FullMktVal`. `PriorTotal` is 0 everywhere. `PrclMuni` is the mailing town (messy), so use `SwisCode` for municipality. Old host `gis.niagaracounty.com` no longer resolves. **Terms of use not yet found.** |
| 2 | Parcels (statewide) | `nysgeohub.ny.gov/.../NYS_Tax_Parcels_Public/FeatureServer` | ❌ for Niagara | 0 | — | 38 counties opted in; Niagara has not. `gisservices.its.ny.gov` copy returned HTTP 500. |
| 3 | Assessment history | data.ny.gov `7vem-aaz7` "Property Assessment Data from Local Assessment Rolls" | ✅ Socrata, keyless | Roll years 2021–2025, ~94.6–94.9k rows each | `swis_code` + `print_key_code` — exact match tested | Gives assessment trend, class changes, full market value. Includes owner names. |
| 4 | Building footprint, size, height | FEMA USA Structures (already in Data Library as `fema-usa-structures`) | ✅ | 115,505 structures with `FIPS='36063'`; 788 over 20,000 sq ft | Point-in-parcel | Occupancy: Commercial 4,530 · Industrial 2,306 · Education 970 · Government 611 · Assembly 458. `HEIGHT`, `SQFEET`. Source imagery dated 2015 (NGA). |
| 5 | Contamination (state) | data.ny.gov `c6ci-rzpg` NYS DEC Environmental Remediation Sites | ✅ daily updates | 216 distinct sites: State Superfund (HW) 144 · Brownfield Cleanup 43 · Environmental Restoration 16 · RCRA 7 · Voluntary 6 | Lat/lon → parcel; `swis_code` | Has site class (02 = significant threat, C = completed, N = no further action), contaminants and owner. One row per operable unit, so dedupe on `program_number`. |
| 6 | Contamination (federal) | EPA `EMEF/efpoints/MapServer` layers 0 Superfund, 1 TRI, 5 Brownfields (0 and 1 already in Library) | ✅ | Bbox: 3 Superfund · 76 TRI · 170 Brownfields (ACRES) | Lat/lon | Layers 2–4 (water, air, hazardous waste handlers) also available. |
| 7 | National Register | NPS `cultural_resources/nrhp_locations/MapServer` 0 points, 1 polygons | ✅ | Bbox: 74 points · 19 polygons | Spatial | Superseded for NY by #8, which is more detailed. |
| 8 | Historic status per building | NYS historic preservation office CRIS: `services.arcgis.com/1xFZPtKn1wKC6POA/.../Building_USN_Points/FeatureServer/2`; `National_Register_Building_Listings/FeatureServer/13`; `Building_District_USN_Polygons/FeatureServer/7` | ✅ | `USNNum LIKE '063%'`: Listed 1,206 · Eligible 957 · Undetermined 1,309 · Not eligible 3,314 · Demolished 138. Bbox: 90 NR building listings, 40 districts | Address + spatial | `EligibilityDesc` is the field that matters. The CRIS site's own GIS data can't be downloaded; these services are the published route. |
| 9 | NYS historic credit tracts | `.../Qualifying_Census_Tracts/FeatureServer` 0 commercial, 1 homeowner | ✅ updated 2026-04-02 | Bbox: 77 commercial, 104 homeowner tracts (need qualifying-status filter) | Spatial | Required for the 20% state credit to stack with the federal 20% credit. |
| 10 | Opportunity Zones 2.0 | HUD `services.arcgis.com/VTyQ9soqVukalItT/.../Opportunity_Zones_2/FeatureServer/0` (eligibility and designation) and `OpportunityZones2` (designated) | ✅ | 13 designated, 9 eligible but not designated, 44 not eligible | Tract `GEOID` | Rev. Proc. 2026-14 round. |
| 11 | Low-income housing credit areas and NMTC | HUD `QUALIFIED_CENSUS_TRACTS_2026`, `Difficult_Development_Areas_2026`, `NMTC20` | ✅ | 12 QCTs in Niagara; NMTC by tract | Tract `GEOID` | NMTC layer uses 2016–2020 ACS. |
| 12 | Brownfield Opportunity Areas | `services2.arcgis.com/okXm0pb6aWH6XOGI/.../BOA_Designations_November2021_Polygons/FeatureServer/0` | ⚠️ live but **stale (Nov 2021)** | 3: Highland Community (Niagara Falls), City of North Tonawanda, Lockport | Spatial | Not hosted by NYS Department of State; check it against the department's current BOA list. |
| 13 | Flood | FEMA NFHL `hazards.fema.gov/.../NFHL/MapServer/28` | ⚠️ TLS handshake fails from this machine | — | — | Esri mirror `services.arcgis.com/P3ePLMYs2RVChkJx/.../USA_Flood_Hazard_Reduced_Set_gdb/FeatureServer/0` works: 4,308 zone polygons in bbox (`FLD_ZONE`, `SFHA_TF`). Prefer NFHL itself; retry from the server. |
| 14 | Zoning | County `ZoneCode` (see #1); Lockport layer `services1.arcgis.com/yisUfwZZ4fyubK3R/.../Lockport_Zoning/FeatureServer/0` (has `NEWZoning`, 2024) | ⚠️ codes only | Niagara Falls top codes: R1-C, R3-B, R2-B, R1-A, C1-A, I2, C2-A, D1-C, C3, I1 | Parcel | Needs a code → allowed-uses table per municipality, written by hand from each ordinance. |
| 15 | Tax foreclosure | Niagara County Treasurer via Auctions International | ⚠️ seasonal, not machine-readable | 2026 auction closed 2026-08-05 | Print key in catalog | The county's auction page is out of date. The next list will appear about four weeks before summer 2027. Plan a scraper for the catalog plus a manual upload fallback. |
| 16 | Vacancy | HUD/USPS aggregated vacancy | ⏳ not tested | — | Tract | HUD requires registration and an organization affiliation for an API token. ACS vacancy works as a keyless fallback. |
| 17 | Original use | Library of Congress Sanborn maps | ⏳ not tested | — | Manual or georeferenced | Useful in the report, not for scoring. |
| 18 | Market | Census ACS 5-year (rent, income, vacancy), LEHD | ⏳ not tested | — | Tract | Standard Census API; a key is optional. |
| 19 | City code enforcement and demolition lists | Niagara Falls, Lockport, North Tonawanda | ❌ no open data found | — | Address | Likely needs a records (FOIL) request. |
| 20 | Land bank inventory | — | ❌ none found | — | — | No public layer turned up. Confirm whether a county or city land bank exists. |

## Gaps, ranked by effect on the score

1. **Commercial building attributes** (year built, floor area, stories, condition).
   Proposed fix: FEMA footprints for area and height, Microsoft/Overture heights to
   cross-check, and CRIS records for age. The county's commercial inventory
   (the real property system's commercial records) would be better, so ask
   Niagara County Real Property Tax Services whether it can be shared.
2. **Zoning meaning.** Hand-build a table of codes to allowed uses for the four
   municipalities that carry codes; everywhere else shows "zoning unknown".
3. **Vacancy and distress at the building level.** Only foreclosure, assessment
   decline and sale history are machine-readable. Vacancy is tract-level unless
   the HUD token is obtained or the cities supply lists.
4. **BOA currency** and **flood endpoint reachability.**
5. **Terms of use for the county parcel service** must be confirmed before it
   becomes a Library entry. Owner names of individuals appear in #1, #3 and #5,
   so keep them in per-parcel reports only, as the plan says.

## Changes this makes to the plan

- The parcel provider targets the county service (#1), not the statewide layer, and
  needs a per-county parcel source in the manifest from the start, since state coverage
  is opt-in.
- Building fit is scored from footprint geometry (#4) rather than assessor
  fields. The depth used for daylight comes from the footprint's minimum
  rotated rectangle.
- Assessment trend (#3) becomes a first-class distress signal.
- Ready for Phase 1 Library entries: #5, #6 (layer 5), #8, #9, #10, #11, #13
  (Esri mirror until NFHL is reachable). #12 waits on a currency check, and #1 on
  the terms check.
