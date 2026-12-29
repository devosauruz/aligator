import {useState} from "react";
import {serverColors,type ServerColor,type Project} from "../lib/model";
import {Button,Icon,Modal,useWorkspace} from "./shared";
import {ProjectMark} from "./icons";

function ColorDialog({p,close}:{p:Project;close:()=>void}){
  const {sample,saveColor}=useWorkspace();
  const [choice,choose]=useState<ServerColor|null>(p.color??null);
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  async function save(){
    setBusy(true);
    setError("");
    try{
      await saveColor(p.id,choice);
      close();
    }catch(e){
      setError(e instanceof Error?e.message:"Could not save the color.");
      setBusy(false);
    }
  }
  return <Modal title="Server color" close={close}>
    <p>Identify <strong>{p.name}</strong> across views. Health and backup status keep their own colors.</p>
    <fieldset className="color-palette" disabled={busy}>
      <legend className="sr-only">Color for {p.name}</legend>
      {[null,...serverColors].map(color=><label key={color??"default"}>
        <input type="radio" name="server-color" value={color??"default"} checked={choice===color}
          onChange={()=>choose(color)}/>
        <ProjectMark color={color}/>{color??"Default"}
        {choice===color&&<Icon name="check" size={17}/>}
      </label>)}
    </fieldset>
    <small>{sample?"Demo preference · Saved only in this browser.":"Shared with authorized operators of this instance."}</small>
    {error&&<p role="alert">{error}</p>}
    <footer>
      <Button className="secondary" onPress={close}>Cancel</Button>
      <Button className="primary" isDisabled={busy||choice===(p.color??null)} onPress={save}>
        {busy?"Saving…":"Save color"}
      </Button>
    </footer>
  </Modal>;
}

export function ServerColorPicker({p}:{p:Project}){
  const [open,setOpen]=useState(false);
  return <>
    <Button className="secondary color-trigger" onPress={()=>setOpen(true)} aria-haspopup="dialog"
      aria-label={"Server color, "+(p.color??"Default")}>
      <span aria-hidden="true" data-server-color={p.color}/> {p.color?"Color · "+p.color:"Server color"}
    </Button>
    {open&&<ColorDialog p={p} close={()=>setOpen(false)}/>}
  </>;
}
