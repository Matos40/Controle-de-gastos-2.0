const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const path=require('node:path');
const root=path.join(__dirname,'..');

function monthWith(cardExpenses=[],expenses=[]){
  return JSON.stringify({selectedMonth:'2026-11',months:{'2026-11':{
    salary:0,budgetLimit:0,extraIncomes:[],expenses,cardExpenses,deletedInstallmentOrigins:[],closed:false,closedAt:null,
  }}});
}
const card=(value,title='Shopee estorno')=>({
  id:'card_ai_test1',title,category:'compras',isInstallment:false,
  installmentValue:value,totalAmount:value,installments:1,currentInstallment:1,
  date:'2026-11-20',paid:false,
});
const load=()=>import('../js/productionV2/model.mjs');

test('estorno Shopee negativo é válido no banco V2 e reduz total líquido',async()=>{
  const {validatePayload}=await load();
  const purchases=[75,34.70,40.17,19.99,150,34.99,250.10,486.17,486.17,111.18,107.76,504.67,790];
  // Total observado na fatura: 3.090,90, considerando a soma correta dos lançamentos.
  const positive=purchases.reduce((a,n)=>a+Math.round(n*100),0);
  assert.equal(positive,309090);
  const entries=purchases.map((n,i)=>({...card(n,'Compra '+i),id:'card_ai_'+i}));
  entries.push(card(-1458.47));
  const parsed=validatePayload(monthWith(entries));
  const cents=parsed.months['2026-11'].cardExpenses.reduce((a,x)=>a+Math.round(x.installmentValue*100),0);
  assert.equal(cents,163243);
});

test('crédito parcial é aceito, mas parcela negativa é rejeitada',async()=>{
 const {validatePayload}=await load();
 const entries=[card(150,'Compra'),{...card(-50),id:'card_ai_credit'}];
 const db=validatePayload(monthWith(entries));
 assert.equal(db.months['2026-11'].cardExpenses.reduce((s,x)=>s+x.installmentValue,0),100);
 const negativeParcel={...card(-50),isInstallment:true,installments:2,currentInstallment:1,installmentOriginId:'origin_1',totalAmount:-100};
 assert.throws(()=>validatePayload(monthWith([negativeParcel])),/PRODUCTION_CONTRACT/);
});

test('despesa comum negativa não passa na validação V2',async()=>{
 const {validatePayload}=await load();
 assert.throws(()=>validatePayload(monthWith([],[{id:'exp1',title:'Teste',category:'compras',amount:-10,type:'one-time',date:'2026-11-20',paid:false}])),/PRODUCTION_CONTRACT/);
});

test('revisão de IA preserva sinal e exibe crédito, sem alterar as parcelas futuras',()=>{
 const source=readFileSync(path.join(root,'js/services/geminiService.js'),'utf8');
 assert.match(source,/parseInvoiceSignedValue\(rawInstVal\) < 0/);
 assert.match(source,/instVal < 0 \? instVal/);
 assert.match(source,/r\.badge\.textContent=item\.installmentValue<0\?'Crédito'/);
 assert.match(source,/amount<0&&\(count!==1\|\|current!==1\|\|total!==amount\)/);
 assert.match(source,/const total=credit\?amount:money\(row\.totalAmount\)/);
});
