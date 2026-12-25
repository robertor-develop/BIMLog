import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { WORKFLOW_LESSONS, helpTopicForContext } from "../artifacts/bimlog/src/lib/help-content.ts";

const folder = process.argv[2];
if (!folder) throw Error("Provide an external Academy export directory");
mkdirSync(folder, {recursive:true});
const escapeXml = (s:string) => s.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;");
for (const lang of ["en","es"] as const) {
  const items = WORKFLOW_LESSONS.map((lesson,index) => {
    const topic = helpTopicForContext(lesson.topic);
    if (!topic.steps.some(step => step.body[lang] === lesson.body[lang])) throw Error("Manual lesson missing");
    const title = escapeXml(lesson.title[lang]);
    const manual = "https://bimlog.app/help?topic=" + lesson.topic;
    const instruction = lang === "en" ? "Practice only in your assigned training project. Show the saved result to your instructor." : "Practique únicamente en el proyecto de formación asignado. Muestre el resultado guardado al instructor.";
    const html = "<p>"+escapeXml(lesson.body[lang])+"</p><p>"+instruction+"</p><p><a href=\""+manual+"\">"+escapeXml(topic.title[lang])+"</a></p>";
    const answers = [lesson.answer,lesson.distractor].map((option,i) => '<answer fraction="'+(i ? 0 : 100)+'" format="plain_text"><text>'+escapeXml(option[lang])+'</text></answer>').join("");
    const name = "<name><text>BIMLog "+(index+1)+" · "+title+"</text></name>";
    return '<question type="description">'+name+'<questiontext format="html"><text>'+escapeXml(html)+'</text></questiontext></question>'+
      '<question type="multichoice">'+name.replace("BIMLog ","BIMLog Q")+'<questiontext format="plain_text"><text>'+escapeXml(lesson.check[lang])+'</text></questiontext><single>true</single><shuffleanswers>1</shuffleanswers>'+answers+'</question>';
  });
  writeFileSync(join(folder,"BIMLog-"+lang+".xml"),'<?xml version="1.0" encoding="UTF-8"?>\n<quiz>\n'+items.join("\n")+'\n</quiz>\n');
}
