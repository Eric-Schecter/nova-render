#include <cmath>
#include <cstring>
#include <fstream>
#include <iostream>
#include <iterator>
#include <nlohmann/json.hpp>
#include <render/GLB.hpp>
#include <stdexcept>

namespace
{
    using Bytes = std::vector<uint8_t>;

    void require(bool valid)
    {
        if (!valid)
            throw std::runtime_error("Unexpected decoded GLB");
    }

    // meshoptimizer v1 stream of three normalized signed short positions, stride 8.
    Bytes triangle()
    {
        std::string doc = R"({
            "asset":{"version":"2.0"},
            "extensionsUsed":["KHR_meshopt_compression","KHR_mesh_quantization"],
            "extensionsRequired":["KHR_meshopt_compression","KHR_mesh_quantization"],
            "buffers":[{"byteLength":40},{"byteLength":24}],
            "bufferViews":[{"buffer":1,"byteLength":24,"byteStride":8,"extensions":{
                "KHR_meshopt_compression":{"buffer":0,"byteLength":39,"byteStride":8,"count":3,"mode":"ATTRIBUTES"}
            }}],
            "accessors":[{"type":"VEC3","componentType":5122,"normalized":true,"count":3,
                          "bufferView":0,"min":[-20000,-15000,0],"max":[20000,22000,0]}],
            "nodes":[{"mesh":0,"extras":{"id":42}}],"scenes":[{"nodes":[0]}],
            "meshes":[{"primitives":[{"attributes":{"POSITION":0}}]}]
        })";
        while (doc.size() % 4)
            doc.push_back(' ');
        const uint32_t n = static_cast<uint32_t>(doc.size());
        Bytes          output;
        auto           word = [&](uint32_t value) {
            for (int i = 0; i < 4; ++i)
                output.push_back(uint8_t(value >> (i * 8)));
        };
        for (auto x : {0x46546c67u, 2u, 68u + n, n, 0x4e4f534au})
            word(x);
        output.insert(output.end(), doc.begin(), doc.end());
        word(40);
        word(0x004e4942);
        output.insert(output.end(), {161, 255, 170, 0, 128, 63, 0, 197, 155, 0,   0,   239, 0, 0, 223, 0, 0, 0, 0, 0, 0,
                                     0,   0,   0,   0, 0,   0,  0, 0,   224, 177, 104, 197, 0, 0, 0,   0, 0, 0, 0});
        return output;
    }

    bool rejected(Bytes bytes, size_t budget)
    {
        try
        {
            render::DecodeGLB(std::move(bytes), budget);
        }
        catch (const std::exception&)
        {
            return true;
        }
        return false;
    }
} // namespace

int main(int argc, char** argv)
{
    try
    {
        auto       input = triangle();
        const auto bytes = render::DecodeGLB(input);
        require(bytes == render::DecodeGLB(bytes));
        uint32_t n;
        std::memcpy(&n, bytes.data() + 12, 4);
        const auto doc = nlohmann::json::parse(bytes.begin() + 20, bytes.begin() + 20 + n);
        require(!doc.contains("extensionsUsed") && !doc.contains("extensionsRequired"));
        require(doc.at("buffers").size() == 1 && doc.at("nodes")[0].at("extras").at("id") == 42);
        const auto& a = doc.at("accessors")[0];
        require(a.at("componentType") == 5126 && !a.contains("normalized"));
        const auto offset = doc.at("bufferViews").at(a.at("bufferView").get<size_t>()).at("byteOffset").get<size_t>();
        const int  coordinates[] = {-20000, -15000, 0, 20000, -15000, 0, 0, 22000, 0};
        require(bytes.size() >= 28 + n + offset + 36);
        for (int i = 0; i < 9; i++)
        {
            float value;
            std::memcpy(&value, bytes.data() + 28 + n + offset + 4 * i, 4);
            require(std::abs(value - coordinates[i] / 32767.f) < 1e-6f);
        }
        require(rejected(input, 59));
        input[input.size() - 40] = 0;
        require(rejected(input, 1024));
        for (int i = 1; i < argc; ++i)
        {
            std::ifstream stream(argv[i], std::ios::binary);
            Bytes         source(std::istreambuf_iterator<char>(stream), {});
            auto          model = render::DecodeGLB(std::move(source));
            require(model == render::DecodeGLB(model));
        }
    }
    catch (const std::exception& e)
    {
        std::cerr << e.what() << '\n';
        return 1;
    }
}
