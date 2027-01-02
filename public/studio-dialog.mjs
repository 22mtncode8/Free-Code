// The same dialog is reused across previews. A delayed close event belongs
// to the previous contents if the current root is still open and connected.
export function dialogSignal(panel,root){
  const controller=new AbortController()
  const changed=()=>{
    if(panel.open && panel.contains(root))return
    observer.disconnect()
    panel.removeEventListener('close',changed)
    controller.abort()
  }
  const observer=new MutationObserver(changed)
  observer.observe(panel,{childList:true})
  panel.addEventListener('close',changed)
  return controller.signal
}
