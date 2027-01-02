// Read-only check of local model files. Does not install, edit a profile, or
// persist an automatic recommendation. In the app, use “Проверить комплект”.
import path from 'node:path'
import { trial } from '../src/setup/kit-trial.mjs'
import { modelOptions, validateSelection } from '../src/setup/model-set.mjs'
import { estimateModels } from '../public/model-sizes.mjs'

const [directory,analysis='q35-9',code='coder-7',device='auto',models=directory]=process.argv.slice(2)
if (!directory) throw Error('node scripts/model-kit-trial.mjs <home> [analysis] [code | -] [auto | cpu | gpu] [modelHome]')
const home=path.resolve(directory),modelHome=path.resolve(models)
const p=validateSelection({analysis,code:code==='-'?'':code,vision:true,device,image:'none'})
const data=await modelOptions(home,{modelHome})
if (!estimateModels(data,p).memory) throw Error('Мало свободной оперативной памяти для безопасного запуска.')
const signal=AbortSignal.timeout(30*60000)
const output=await trial(home,modelHome,p,entry=>console.log(JSON.stringify(entry)),signal)
console.log(JSON.stringify({key:output.key,suite:output.suite,ms:output.ms,passed:output.passed,checks:output.checks.length}))
if (!output.passed) process.exitCode=1
