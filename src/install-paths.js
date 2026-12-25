import path from 'node:path';

export function installPaths(home) {
  const base=path.join(home,'.mail-mcp');
  const [app,next,previous]=['app','app.new','app.old'].map(name=>path.join(base,name));
  return {base,app,next,previous,copies:[next,previous,app],receipt:path.join(base,'receipt.json')};
}

export function startCommand(app,script='employee.js') {
  return {
    command:path.join(app,'node'),
    args:['--use-system-ca','--disable-sigusr1',path.join(app,'src',script)]
  };
}
