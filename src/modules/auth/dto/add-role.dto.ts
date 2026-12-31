import { OmitType } from "@nestjs/swagger";
import { IsISO8601, IsOptional } from "class-validator";
import { RegisterDto } from "./register.dto";

export class AddRoleDto extends OmitType(RegisterDto, ["email", "password"] as const) {
  @IsOptional()
  @IsISO8601()
  draftUpdatedAt?: string;
}
