import { execFileSync } from 'node:child_process';
import { existsSync, cpSync, readFileSync, writeFileSync } from 'node:fs';
const ref = '4bcd57a509fb339b44edb0465eb3e286888b358b';
const stage = process.argv.includes('--stage');
const root = stage ? 'staged' : 'trueforge';
const git = (...args) => execFileSync('git', ['-C',root,...args],{encoding:'utf8'}).trim();
if (stage) cpSync('upstream',root,{recursive:true});
else {
  if (!existsSync(root)) {
    execFileSync('git',['init',root]);
    git('remote','add','origin','https://github.com/truefoundry/trueforge.git');
  }
  if (git('remote','get-url','origin') !== 'https://github.com/truefoundry/trueforge.git' || git('status','--porcelain')) throw Error('Expected a clean TrueForge checkout');
  git('fetch','--depth=1','origin',ref);
  git('switch','--detach',ref);
}
const base = root+'/packages/frontend/';
function modify(file, replacements){
  const path = base+file;
  let source = readFileSync(path,'utf8');
  for(const [before,after] of replacements){
    if(!source.includes(before)) throw Error('Unexpected source in '+file);
    source = source.replace(before,after);
  }
  writeFileSync(path,source);
}
modify('index.html',[['<title>TrueForge</title>','<title>Kneel</title>']]);
modify('src/App.tsx',[
  ["import { AuthErrorScreen } from './AuthErrorScreen';","import { AuthErrorScreen } from './AuthErrorScreen';\nimport kneelMark from './kneel.svg';"],
  ["className: 'harness-primary-gradient',","className: 'harness-primary-gradient',\n  brand: { mode: 'icon-title', name: 'Kneel', icon: kneelMark },"],
  ['/** Host brand: solid indigo-500 in light; gradient fill in dark (see `index.css`). */','/** Kneel action colors */'],
  ['harness-primary-gradient','kneel'],['#6366F1','#12604f'],['#3d2dd4','#094638']
]);
modify('src/GetStartedScreen.tsx',[
  ["import { BrandLogo } from '@truefoundry/trueforge-ui';","import mark from './kneel.svg';"],
  ['<BrandLogo','<img src={mark} alt=""'],['Welcome to TrueForge','Kneel'],['Let&apos;s Get Started','Sign in to your workspace']
]);
modify('src/main.tsx',[["import './index.css';","import './index.css';\nimport './kneel.css';"]]);
for(const name of ['kneel.css','kneel.svg']) cpSync(name,base+'src/'+name);
if(!stage) {
  writeFileSync(root+'/.changeset/kneel-workspace.md','---\n"@truefoundry/trueforge": patch\n---\n\nApply Kneel host branding.\n');
  console.log('Kneel applied. Install with pnpm --dir trueforge install --frozen-lockfile');
}
