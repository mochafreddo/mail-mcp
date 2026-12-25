import path from 'node:path';

export function installPaths(home) {
  const base=path.join(home,'.mail-mcp');
  const [app,next,previous,lock]=['app','app.new','app.old','lock'].map(name=>path.join(base,name));
  return {base,app,next,previous,lock,receipt:path.join(base,'receipt.json')};
}

export function startCommand(app,script='employee.js') {
  return {
    command:path.join(app,'node'),
    args:['--use-system-ca','--disable-sigusr1',path.join(app,'src',script)]
  };
}
