const assert=require('node:assert/strict'),fs=require('node:fs');
const element=()=>({setAttribute(){},children:[],append(v){this.children.push(v)},replaceChildren(){this.children=[]},style:{}});
const nodes={},tabs=[element(),element(),element()];
const document={querySelector:k=>nodes[k]??=element(),querySelectorAll:()=>tabs,createElement:element};
new Function('document',fs.readFileSync('preview.html','utf8').split('<script>')[1].split('</script>')[0])(document);
const check=v=>assert.equal(nodes['#status'].textContent,v);
check('Approval required');
nodes['#actions'].children[0].onclick();check('Approved once');
tabs[1].onclick();check('Read only');tabs[2].onclick();nodes['#actions'].children[0].onclick();check('Upload confirmed');
tabs[0].onclick();check('Approved once');nodes['#reset'].onclick();nodes['#actions'].children[1].onclick();check('Rejected');
console.log('Preview state tests passed')
