// Narrow declaration of the installed mailparser Promise API used here.
// Runtime data still passes the existing bounded parsing/output guards.
declare module 'mailparser' {
 export function simpleParser(input:Buffer,options?:{skipHtmlToText?:boolean;skipTextToHtml?:boolean;skipImageLinks?:boolean}):Promise<{
  text?:string;attachments?:Array<{filename?:string;contentType:string;size:number}>;
 }>;
}
