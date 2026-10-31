import { OmitType } from "@nestjs/swagger";
import { RegisterDto } from "./register.dto";

export class AddRoleDto extends OmitType(RegisterDto, ["email", "password"] as const) {}
