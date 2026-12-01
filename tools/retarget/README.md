# Retargeting a rigged character onto the Quaternius animations

Used for the City Soldier (public/models/City Soldier by buh.glb). `convert.mjs` takes the SWAT model (the
animations), a rigged character and an output path, and:

- copies the SWAT clips onto the character's bones (world-space, with the arms/legs lined up for A- vs T-poses),
- renames the bones to the Quaternius names (Body, UpperArm.L, Foot.R…) so src/character.js can pose them,
- moves the feet under the rig's root (like the Quaternius rigs) and adds a ShinEnd marker on each lower leg,
- removes the gun it held, cameras and the old pose, and shrinks the textures to 512px WebP.

The bone MAP in convert.mjs is for the City Soldier's rig ("Bone.013_base_soldier1"…); another model needs its own.

    npm i @gltf-transform/core@4 @gltf-transform/extensions@4 @gltf-transform/functions@4 sharp three@0.170.0
    node convert.mjs "../../public/models/SWAT by Quaternius - Btfn3G5Xv4.glb" in.glb out.glb

(Install these in a scratch folder, not the game's package.json.)
