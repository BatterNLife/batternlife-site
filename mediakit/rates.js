const {chromium}=require('playwright');(async()=>{const b=await chromium.launch();const p=await b.newPage({viewport:{width:816,height:1056}});
await p.goto('file:///home/claude/work/mediakit/rates.html');await p.waitForTimeout(1500);
console.log(await p.evaluate(()=>[...document.querySelectorAll('.page')].map(x=>Math.round(x.getBoundingClientRect().height))));
await p.pdf({path:'/home/claude/work/mediakit/batternlife-rate-sheet.pdf',width:'8.5in',height:'11in',printBackground:true,preferCSSPageSize:true});await b.close()})();
