export const MESSAGE_LIMITS={messageId:512,subject:1024,addresses:20,addressName:256,address:320,attachments:50,filename:512,contentType:128} as const;
export const SHORTENABLE_FIELDS=['messageId','subject','from','to','attachments'] as const;
export type ShortenedField=typeof SHORTENABLE_FIELDS[number];
