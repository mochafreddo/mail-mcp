// Narrow declaration of the installed html-to-text API used here.
// Runtime data still passes the existing bounded parsing/output guards.
declare module 'html-to-text' {
 export function convert(html:string,options:{limits:{maxDepth:number;ellipsis:string}}):string;
}
