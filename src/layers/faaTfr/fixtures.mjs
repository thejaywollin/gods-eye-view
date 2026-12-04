/** XNOTAM documents and list entries, cut down from real tfr.faa.gov answers, for tests. */

const avx = (lat, lon) =>
  `<Avx><codeDatum>WGE</codeDatum><codeType>GRC</codeType><geoLat>${lat}</geoLat><geoLong>${lon}</geoLong></Avx>`;

/** One security TFR: area A by its merged boundary, area B only by its base part (two points and a clockwise arc). */
export const SECURITY_XML = `﻿<XNOTAM-Update xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" version="0.1" origin="" created="2026-12-03T21:06:21">
  <Group><Add><Not>
    <NotUid><txtNameAcctFac>FDC</txtNameAcctFac><dateIndexYear>2026</dateIndexYear><noSeqNo>1125</noSeqNo><txtLocalName>261204 DOD Los Angeles</txtLocalName></NotUid>
    <dateEffective>2026-12-04T20:00:00</dateEffective>
    <dateExpire>2026-12-05T04:00:00</dateExpire>
    <codeTimeZone>PST</codeTimeZone>
    <AffLocGroup><txtNameCity>Los Angeles</txtNameCity><txtNameUSState>CALIFORNIA</txtNameUSState></AffLocGroup>
    <codeFacility>ZLA</codeFacility>
    <TfrNot>
      <codeType>99.7</codeType>
      <TFRAreaGroup>
        <aseTFRArea>
          <AseUid><codeType>RAS</codeType><codeId>1577</codeId></AseUid>
          <txtName>Area A</txtName>
          <codeDistVerUpper>HEI</codeDistVerUpper><valDistVerUpper>2000</valDistVerUpper><uomDistVerUpper>FT</uomDistVerUpper>
          <codeDistVerLower>HEI</codeDistVerLower><valDistVerLower>0</valDistVerLower><uomDistVerLower>FT</uomDistVerLower>
          <ScheduleGroup><isTimeSeparate>FALSE</isTimeSeparate><dateEffective>2026-12-04T20:00:00</dateEffective><dateExpire>2026-12-05T04:00:00</dateExpire></ScheduleGroup>
        </aseTFRArea>
        <Aac><AacUid><AseUidChi><codeType>RAS</codeType><codeId>1577</codeId></AseUidChi><AseUidPar><codeType>PART</codeType><codeId>1578</codeId></AseUidPar></AacUid><codeType>BOM</codeType><codeOpr>BASE</codeOpr></Aac>
        <abdMergedArea>
          <AbdUid><AseUid><codeType>RAS</codeType><codeId>1577</codeId></AseUid></AbdUid>
          <txtRmk>1577</txtRmk>
          ${avx('33.97N', '118.43W')}${avx('33.97N', '118.40W')}${avx('33.94N', '118.40W')}${avx('33.97N', '118.43W')}
        </abdMergedArea>
        <aseShapes><AseUid><codeType>PART</codeType><codeId>1578</codeId></AseUid>
          <Abd><Avx><codeDatum>WGE</codeDatum><codeType>CIR</codeType><geoLat>33.93861111N</geoLat><geoLong>118.43027778W</geoLong><valRadiusArc>2.0</valRadiusArc><uomRadiusArc>NM</uomRadiusArc></Avx></Abd>
        </aseShapes>
      </TFRAreaGroup>
      <TFRAreaGroup>
        <aseTFRArea>
          <AseUid><codeType>RAS</codeType><codeId>1600</codeId></AseUid>
          <txtName>Area B</txtName>
          <codeDistVerUpper>ALT</codeDistVerUpper><valDistVerUpper>180</valDistVerUpper><uomDistVerUpper>FL</uomDistVerUpper>
          <codeDistVerLower>ALT</codeDistVerLower><valDistVerLower>9000</valDistVerLower><uomDistVerLower>FT</uomDistVerLower>
        </aseTFRArea>
        <Aac><AacUid><AseUidChi><codeType>RAS</codeType><codeId>1600</codeId></AseUidChi><AseUidPar><codeType>PART</codeType><codeId>1601</codeId></AseUidPar></AacUid><codeType>BOM</codeType><codeOpr>BASE</codeOpr></Aac>
        <aseShapes><AseUid><codeType>PART</codeType><codeId>1601</codeId></AseUid>
          <Abd>
            <Avx><codeType>GRC</codeType><geoLat>31.56805556N</geoLat><geoLong>110.19333333W</geoLong><Frd><FrdUid><DpnUid><geoLat>1.0N</geoLat><geoLong>1.0W</geoLong></DpnUid></FrdUid></Frd></Avx>
            <Avx><codeType>GRC</codeType><geoLat>31.58694444N</geoLat><geoLong>110.50555556W</geoLong></Avx>
            <Avx><codeType>CWA</codeType><geoLatArc>31.5775N</geoLatArc><geoLongArc>110.34944444W</geoLongArc><valRadiusArc>8.0</valRadiusArc><uomRadiusArc>NM</uomRadiusArc></Avx>
            <Avx><codeType>GRC</codeType><geoLat>31.56805556N</geoLat><geoLong>110.19333333W</geoLong></Avx>
          </Abd>
        </aseShapes>
      </TFRAreaGroup>
    </TfrNot>
    <txtDescrTraditional>!FDC 6/1125 ZLA CA..AIRSPACE LOS ANGELES, CA..TEMPORARY FLIGHT RESTRICTIONS. DECEMBER 4, 2026 LOCAL. PURSUANT TO 49 USC 40103(B)(3) THE FAA CLASSIFIES THE AIRSPACE DEFINED IN THIS NOTAM AS 'NTL DEFENSE AIRSPACE'. PILOTS WHO DO NOT ADHERE TO THE FOLLOWING PROC MAY BE INTERCEPTED. JOHN DOE, TEL 555-0100, IS THE POINT OF CONTACT FOR THIS NOTAM AND EVERYTHING ELSE THAT FOLLOWS.</txtDescrTraditional>
    <txtDescrModern>&lt;html&gt;&lt;b&gt;ignored&lt;/b&gt;&lt;/html&gt;</txtDescrModern>
  </Not></Add></Group>
</XNOTAM-Update>`;

/** A nationwide notice: no area has a shape. */
export const NOTICE_XML = `<XNOTAM-Update><Group><Add><Not>
  <dateEffective>1970-01-01T00:00:00</dateEffective>
  <AffLocGroup><txtNameUSState>UNITED STATES</txtNameUSState></AffLocGroup>
  <TfrNot><codeType>99.7</codeType><TFRAreaGroup><aseTFRArea>
    <AseUid><codeType>RAS</codeType><codeId>286</codeId></AseUid>
    <codeDistVerUpper>HEI</codeDistVerUpper><valDistVerUpper>0</valDistVerUpper><uomDistVerUpper>FT</uomDistVerUpper>
  </aseTFRArea></TFRAreaGroup></TfrNot>
  <txtDescrTraditional>!FDC 6/8818 ...SPECIAL NOTICE...</txtDescrTraditional>
</Not></Add></Group></XNOTAM-Update>`;

/** A space-operations TFR that has ended by `NOW`. */
export const ENDED_XML = SECURITY_XML.replace(
  '<codeType>99.7</codeType>',
  '<codeType>91.143</codeType>',
).replaceAll('2026-12-05T04:00:00', '2026-12-04T19:00:00');

export const LIST = [
  {
    notam_id: '6/1125',
    facility: 'ZLA',
    state: 'CA',
    type: 'SECURITY',
    description: 'Los Angeles, CA, Friday, December 4, 2026 Local',
    mod_abs_time: '202612040256',
  },
  {
    notam_id: '6/8818',
    facility: 'Not',
    state: '',
    type: 'SECURITY',
    description: 'Nationwide notice',
    mod_abs_time: '201603231540',
  },
  {
    notam_id: '6/0513',
    facility: 'ZJX',
    state: 'FL',
    type: 'SPACE OPERATIONS',
    description: 'Cape Canaveral, FL',
    mod_abs_time: '202612010000',
  },
  // A duplicate and an id that is not a NOTAM: both skipped.
  { notam_id: '6/1125', type: 'SECURITY' },
  { notam_id: '../etc', type: 'SECURITY' },
];

/** Before area A starts. */
export const BEFORE = Date.parse('2026-12-04T12:00:00Z');
/** While area A is in force. */
export const DURING = Date.parse('2026-12-04T21:00:00Z');
