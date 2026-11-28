import { Role } from "@prisma/client";
import { IsEnum } from "class-validator";

export class ActiveRoleDto {
  @IsEnum(Role)
  role!: Role;
}
