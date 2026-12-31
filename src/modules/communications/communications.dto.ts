import { Transform, Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  Equals,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUrl,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested
} from "class-validator";

const trim = ({ value }: { value: unknown }) => (typeof value === "string" ? value.trim() : value);

export class MessageDto {
  @Transform(trim)
  @IsString()
  @Length(1, 160)
  @Matches(/^[^\r\n]+$/)
  subject!: string;
  @Transform(trim)
  @IsString()
  @Length(1, 180)
  title!: string;
  @Transform(trim)
  @IsString()
  @Length(1, 12000)
  body!: string;
}

export class RuleDto extends MessageDto {
  @IsBoolean() enabled!: boolean;
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(3)
  @IsInt({ each: true })
  @Min(0, { each: true })
  @Max(90, { each: true })
  delays!: number[];
}

export class CampaignDto extends MessageDto {
  @IsOptional()
  @MaxLength(1024)
  @IsUrl({ protocols: ["https"], require_protocol: true, disallow_auth: true })
  photo?: string;
  @IsOptional()
  @MaxLength(1024)
  @IsUrl({ protocols: ["https"], require_protocol: true, disallow_auth: true })
  link?: string;
  @IsOptional() @Transform(trim) @Length(1, 60) button?: string;
  @IsOptional() @Transform(trim) @Length(1, 60) group?: string;
}

export class ScheduleDto {
  @Equals(true) confirmed!: boolean;
  @IsOptional() @IsISO8601({ strict: true }) at?: string;
}

export class ImportContactDto {
  @Transform(({ value }) => (typeof value === "string" ? value.trim().toLowerCase() : value))
  @IsEmail()
  @MaxLength(254)
  email!: string;
  @Transform(trim) @IsString() @MaxLength(80) firstName!: string;
  @IsIn(["site", "congres"]) source!: string;
  @IsIn(["confirmed", "unsubscribed", "invalid", "unknown", "test"]) status!: string;
  @IsOptional() @IsISO8601({ strict: true }) consentAt?: string;
}

export class ImportDto {
  @IsBoolean() confirm!: boolean;
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(1000)
  @ValidateNested({ each: true })
  @Type(() => ImportContactDto)
  contacts!: ImportContactDto[];
}

export class GroupDto {
  @IsArray() @ArrayMaxSize(15) @IsString({ each: true }) @Length(1, 60, { each: true }) groups!: string[];
}
export class UnsubscribeDto {
  @IsString() @Length(20, 128) token!: string;
}
