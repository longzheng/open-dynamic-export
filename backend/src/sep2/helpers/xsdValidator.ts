import fs from 'node:fs';
import path from 'node:path';
import { XmlDocument, XsdValidator } from 'libxml2-wasm';
import { xmlRegisterFsInputProviders } from 'libxml2-wasm/lib/nodejs.mjs';

// allow XML include to work in Node.js environment
// https://jameslan.github.io/libxml2-wasm/v0.5/documents/Parsing_and_Serializing.html#nodejs
xmlRegisterFsInputProviders();

// cache the XsdValidator instance to be re-used across tests
let validator: XsdValidator | undefined;
const schemaPath = path.resolve(
    import.meta.dirname,
    '../../../tests/envoy-schema/csipaus-core.xsd',
);

export function validateXml(xml: string):
    | {
          valid: true;
      }
    | {
          valid: false;
          errors: string[];
      } {
    validator =
        validator ??
        XsdValidator.fromDoc(
            XmlDocument.fromBuffer(fs.readFileSync(schemaPath), {
                url: schemaPath,
            }),
        );

    try {
        using doc = XmlDocument.fromString(xml);
        validator.validate(doc);

        return { valid: true };
    } catch (error) {
        const errorMessage =
            error instanceof Error ? error.message : String(error);

        console.error('XML validation error:', errorMessage);
        console.error('Generated XML:');
        console.error(xml);

        return {
            valid: false,
            errors: [errorMessage],
        };
    }
}
