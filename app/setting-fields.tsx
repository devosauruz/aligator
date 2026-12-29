import {Switch} from "@heroui/react/switch";
import {Input} from "./shared";
import type {Preferences} from "../lib/settings";

export type Editor = {values:Preferences; patch:(changes:Partial<Preferences>)=>void};

export function NumberField({label,name,value,min,max,unit,onChange}:{
  label:string; name:string; value:number; min:number; max:number; unit:string; onChange:(n:number)=>void;
}) {
  const invalid=!Number.isInteger(value)||value<min||value>max;
  return <label className="number-field">
    <span>{label}{invalid&&<small className="bad" id={name+"-hint"}>Use a whole number from {min} to {max}.</small>}</span>
    <span className="quantity">
      <Input name={name} aria-label={label} type="number" inputMode="numeric" required
        aria-invalid={invalid} aria-describedby={invalid?name+"-hint":undefined}
        value={Number.isFinite(value)?value:""} min={min} max={max} step={1}
        onChange={e=>onChange(e.target.valueAsNumber)}/>
      <small>{unit}</small>
    </span>
  </label>;
}

export function SettingSwitch({label,detail,selected,onChange}:{
  label:string;detail:string;selected:boolean;onChange:(value:boolean)=>void;
}) {
  return <Switch aria-label={label} className="setting-switch" isSelected={selected} onChange={onChange}>
    <Switch.Content className="switch-row">
      <span>{label}<small>{detail}</small></span>
      <Switch.Control className="switch-track"><Switch.Thumb className="switch-knob"/></Switch.Control>
    </Switch.Content>
  </Switch>;
}
