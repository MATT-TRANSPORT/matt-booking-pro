import {PDFDocument} from "pdf-lib";
import {strToU8,zipSync} from "fflate";

export type ClubMonth = {
  code:string;month:string;rides:number;net:number;welcome:number;tier:number;commission:number
};

export function closedMonth() {
  const local = new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Warsaw"}).format(new Date());
  const first = new Date(local.slice(0,7)+"-01T00:00:00Z");
  first.setUTCMonth(first.getUTCMonth()-1);
  return first.toISOString().slice(0,10);
}

function reportRows(row:ClubMonth) {
  return [
    ["Kod",row.code],["Okres",row.month.slice(0,7)],["Rezerwacje",row.rides],
    ["Netto PLN",row.net],["W okresie powitalnym PLN",row.welcome],["Prowizja PLN",row.commission]
  ];
}

export async function makePdf(row:ClubMonth) {
  const pdf=await PDFDocument.create();
  const page=pdf.addPage([595,842]);
  page.drawText("MATT TRANSPORT  /  PARTNER CLUB",{x:45,y:775,size:19});
  reportRows(row).forEach(([key,value],i)=>{
    const y=715-i*38;
    page.drawText(String(key),{x:45,y,size:13});
    page.drawText(String(value),{x:290,y,size:12});
  });
  return pdf.save();
}

export function makeExcel(row:ClubMonth) {
  // Strings here are fixed labels, ISO dates and restricted partner codes.
  const xml=reportRows(row).map(pair=>"<row>"+pair.map(value=>
    typeof value==="number" ? "<c><v>"+value+"</v></c>" :
    '<c t="inlineStr"><is><t>'+value+'</t></is></c>'
  ).join("")+"</row>").join("");
  const schema="http://schemas.openxmlformats.org/";
  const ns=schema+"spreadsheetml/2006/main";
  const rel=schema+"officeDocument/2006/relationships";
  const type="application/vnd.openxmlformats-officedocument.spreadsheetml.";
  function relationship(kind:string,target:string) {
    return strToU8(`<Relationships xmlns="${schema}package/2006/relationships"><Relationship Id="rId1" Type="${rel}/${kind}" Target="${target}"/></Relationships>`);
  }
  return zipSync({
    "[Content_Types].xml":strToU8(`<Types xmlns="${schema}package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Override PartName="/xl/workbook.xml" ContentType="${type}sheet.main+xml"/>
      <Override PartName="/xl/worksheets/sheet1.xml" ContentType="${type}worksheet+xml"/></Types>`),
    "_rels/.rels":relationship("officeDocument","xl/workbook.xml"),
    "xl/_rels/workbook.xml.rels":relationship("worksheet","worksheets/sheet1.xml"),
    "xl/workbook.xml":strToU8(`<workbook xmlns="${ns}" xmlns:r="${rel}"><sheets><sheet name="Partner" sheetId="1" r:id="rId1"/></sheets></workbook>`),
    "xl/worksheets/sheet1.xml":strToU8(`<worksheet xmlns="${ns}"><cols><col min="1" max="2" width="40" customWidth="1"/></cols><sheetData>${xml}</sheetData></worksheet>`)
  });
}