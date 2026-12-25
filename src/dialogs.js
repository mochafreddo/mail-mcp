import {MailError} from './mail.js';
import {runCommand} from './run-command.js';

const clientNames={codex:'Codex','claude-code':'Claude Code','claude-desktop':'Claude Desktop',cursor:'Cursor'};
const CANCEL='취소';

function quoted(text) {
  return '"'+text.replace(/[\\"]/g,'\\$&').replaceAll('\n','\\n')+'"';
}

export function dialogScript({message,buttons,answer,hidden=false}) {
  const field=answer===undefined?'':` default answer ${quoted(answer)} hidden answer ${hidden}`;
  const result=answer===undefined?'button returned':'text returned';
  return `activate\n${result} of (display dialog ${quoted(message)} with title "Mail MCP"${field}`+
    ` buttons {${[CANCEL,...buttons].map(quoted).join(', ')}} default button ${quoted(buttons.at(-1))} cancel button ${quoted(CANCEL)})`;
}

export async function runScript(script,signal) {
  // The script goes through stdin so that the address does not appear in process arguments.
  const {status,stdout,stderr}=await runCommand('/usr/bin/osascript',['-'],{input:script,signal})
    .catch(()=>({stderr:''}));
  if (status===0) return stdout.slice(0,-1);
  throw new MailError(stderr.includes('(-128)')?'USER_CANCELLED':'DIALOG_UNAVAILABLE');
}

const show=(options,signal)=>runScript(dialogScript(options),signal);

export async function askPassword({username,notice='',signal}) {
  const password=await show({hidden:true,answer:'',buttons:['확인'],
    message:`${notice}비즈메카 메일의 POP3/IMAP 전용 비밀번호를 입력하세요.\n\n계정: ${username}`},signal);
  if (!password || [...password].length>256 || /[\0\r\n]/.test(password)) throw new MailError('PASSWORD_REJECTED');
  return password;
}

export const setupDialogs={
  askPassword,
  askAddress:({username='',notice=''})=>show({answer:username,buttons:['확인'],
    message:`${notice}비즈메카 메일 주소 전체를 입력하세요.\n\n예: name@example.com`}),
  async choosePasswordSaving({clients,mailSince}) {
    const save='저장';
    const choice=await show({buttons:[save,'저장 안 함'],message:`Mail MCP가 비즈메카 받은편지함을 읽기 전용으로 연결합니다.

연결할 프로그램: ${clients.map(client=>clientNames[client]).join(', ')}
읽을 수 있는 메일: ${mailSince}

• 에이전트가 읽은 메일은 그 AI 서비스 회사로 전송될 수 있습니다.
• 보호 범위는 이 컴퓨터의 사용자 계정까지입니다. 같은 계정으로 실행되는 프로그램이나 명령을 실행할 수 있는 에이전트는 저장된 비밀번호와 실행 중인 서버의 메모리를 읽고 설치된 코드를 바꿀 수 있습니다. 메일 내용에 속은 에이전트도 마찬가지입니다.
• 비밀번호가 유출되면 메일 발송에도 쓰일 수 있습니다. 다른 곳에 쓰지 않는 긴 비밀번호를 쓰고 비즈메카의 해외 접속 제한을 켜 두세요.

비밀번호를 이 컴퓨터에 저장할까요? 저장하지 않으면 메일 서버가 시작될 때마다 처음 한 번 입력합니다. 전에 저장한 비밀번호는 지워집니다.`});
    return choice===save;
  },
  confirmNewMailbox:()=>show({buttons:['계속'],
    message:'메일 서버의 받은편지함이 처음 연결한 때와 달라졌습니다. 받은편지함이 다시 만들어졌거나 서버가 바뀌었을 수 있습니다.\n\n지금 받은편지함으로 계속 연결할까요?'}),
  confirmRemoval:({clients})=>show({buttons:['제거'],
    message:`Mail MCP가 추가한 항목을 모두 제거합니다.\n\n• 연결 설정: ${clients.map(client=>clientNames[client]).join(', ')||'없음'}\n• 저장된 비밀번호와 설정 기록\n• 설치된 프로그램\n\n메일 서버의 메일은 지우지 않습니다.`})
};
